import { StrictMode, type PropsWithChildren } from 'react';
import { act, cleanup, renderHook } from '@testing-library/react';
import { afterEach, expect, test, vi } from 'vitest';
import type { ProjectSnapshot } from '../../shared/types';
import {
  PromptBundleControllerEngine,
  type PromptBundleControllerBridge,
} from './prompt-export-controller-core';
import { controllerExportFailure } from './export-failure-catalog';
import { usePromptBundleController } from './usePromptBundleController';

afterEach(cleanup);

function emptySnapshot(): ProjectSnapshot {
  return {
    projectPath: 'P:/opaque-project-grant',
    project: {
      schemaVersion: 3,
      collections: [
        {
          id: 'collection',
          name: 'Empty collection',
          archived: false,
          createdAt: '2026-09-07T10:00:00.000Z',
          updatedAt: '2026-09-07T10:00:00.000Z',
          overallContext: '',
        },
      ],
      id: 'project',
      name: 'Project',
      description: '',
      createdAt: '2026-09-07T10:00:00.000Z',
      updatedAt: '2026-09-07T10:00:00.000Z',
      status: 'active',
      favourite: false,
      screenshots: [],
      exportPreferences: {
        includeOriginalScreenshots: false,
        includeAnnotationMetadata: false,
        template: 'default',
      },
    },
    thumbnails: {},
    recoveryFound: false,
  };
}

test('remains usable after the React Strict Mode effect cleanup probe', async () => {
  const getSavedContext = vi.fn(async () => ({
    snapshot: emptySnapshot(),
    collectionId: 'collection',
  }));
  const wrapper = ({ children }: PropsWithChildren) => <StrictMode>{children}</StrictMode>;
  const { result } = renderHook(
    () =>
      usePromptBundleController({
        getSavedContext,
        bridge: {} as PromptBundleControllerBridge,
      }),
    { wrapper },
  );

  let outcome: Awaited<ReturnType<typeof result.current.open>> | undefined;
  await act(async () => {
    outcome = await result.current.open();
  });

  expect(outcome).toEqual({ ok: true });
  expect(result.current.isOpen).toBe(true);
  expect(result.current.noContentMessage).toContain('no screenshots');
  expect(getSavedContext).toHaveBeenCalledOnce();
});

test('checks the current dialog after an action opens it, and keeps errors reportable when it closes', async () => {
  const { result } = renderHook(() =>
    usePromptBundleController({
      getSavedContext: async () => {
        throw new Error('Cannot save D:/private/project');
      },
      bridge: {} as PromptBundleControllerBridge,
    }),
  );
  const original = result.current;
  await act(async () => {
    const failure = await original.open();
    expect(failure.ok).toBe(false);
    if (!failure.ok) expect(original.isErrorShowing(failure.error)).toBe(true);
  });
  const failure = result.current.error!;
  act(() => result.current.close());
  expect(original.isErrorShowing(failure)).toBe(false);
});

test('Try again repeats the failed action before cards exist', async () => {
  const getSavedContext = vi.fn<() => Promise<{ snapshot: ProjectSnapshot; collectionId: string }>>(
    async () => {
      throw new Error('Save failed');
    },
  );
  const { result } = renderHook(() =>
    usePromptBundleController({
      getSavedContext,
      bridge: {} as PromptBundleControllerBridge,
    }),
  );
  await act(async () => {
    await result.current.open();
  });
  getSavedContext.mockImplementation(async () => ({ snapshot: emptySnapshot(), collectionId: 'collection' }));
  await act(async () => {
    expect(await result.current.retry()).toEqual({ ok: true });
  });
  expect(result.current.error).toBeUndefined();
  expect(getSavedContext).toHaveBeenCalledTimes(2);
});

test('a disposed action without a displayed error leaves retry harmless', async () => {
  const rejected = vi.spyOn(PromptBundleControllerEngine.prototype, 'copyImage').mockResolvedValue({
    ok: false,
    error: controllerExportFailure('disposed'),
  });
  const getSavedContext = vi.fn(async () => ({ snapshot: emptySnapshot(), collectionId: 'collection' }));
  const { result } = renderHook(() =>
    usePromptBundleController({ getSavedContext, bridge: {} as PromptBundleControllerBridge }),
  );
  try {
    await act(async () => {
      await result.current.open();
    });
    await act(async () => {
      await result.current.copyImage(1);
    });
    await act(async () => {
      expect((await result.current.retry()).ok).toBe(true);
    });
    expect(result.current.canRetry).toBe(false);
    expect(getSavedContext).toHaveBeenCalledOnce();
    expect(rejected).toHaveBeenCalledOnce();
  } finally {
    rejected.mockRestore();
  }
});

test('waits for a quiet saved revision and cancels speculative work on edits and unmount', () => {
  vi.useFakeTimers();
  const start = vi.spyOn(PromptBundleControllerEngine.prototype, 'preload').mockResolvedValue();
  const stop = vi.spyOn(PromptBundleControllerEngine.prototype, 'cancelPreload');
  const saved = vi.fn();
  const snapshot = emptySnapshot();
  let idle: IdleRequestCallback | undefined;
  vi.stubGlobal('requestIdleCallback', (callback: IdleRequestCallback) => {
    idle = callback;
    return 1;
  });
  vi.stubGlobal('cancelIdleCallback', () => {
    idle = undefined;
  });
  try {
    const hook = renderHook(
      ({ revision }) =>
        usePromptBundleController({
          getSavedContext: saved,
          bridge: {} as PromptBundleControllerBridge,
          preload: revision
            ? {
                snapshot,
                collectionId: 'collection',
                revision,
                includeSourceContext: false,
                includeRecognisedText: false,
              }
            : undefined,
        }),
      { initialProps: { revision: 'one' } },
    );
    act(() => vi.advanceTimersByTime(1200));
    hook.rerender({ revision: 'two' });
    act(() => vi.advanceTimersByTime(1200));
    expect(idle).toBeUndefined();
    act(() => vi.advanceTimersByTime(300));
    expect(start).not.toHaveBeenCalled();
    act(() => idle!({ didTimeout: false, timeRemaining: () => 30 }));
    expect(start).toHaveBeenCalledExactlyOnceWith({ snapshot, collectionId: 'collection' });
    expect(saved).not.toHaveBeenCalled();
    stop.mockClear();
    hook.rerender({ revision: '' });
    expect(stop).toHaveBeenCalled();
    hook.rerender({ revision: 'three' });
    act(() => vi.advanceTimersByTime(1500));
    expect(idle).toBeDefined();
    hook.unmount();
    expect(idle).toBeUndefined();
  } finally {
    cleanup();
    start.mockRestore();
    stop.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});

test('resumes a visible open dialog after hiding cancels its preparation', async () => {
  const start = vi.spyOn(PromptBundleControllerEngine.prototype, 'preload').mockResolvedValue();
  const stop = vi.spyOn(PromptBundleControllerEngine.prototype, 'cancelPreload');
  const visibility = vi.spyOn(document, 'hidden', 'get').mockReturnValue(false);
  vi.useFakeTimers();
  const schedule = vi.fn(() => 1);
  vi.stubGlobal('requestIdleCallback', schedule);
  vi.stubGlobal('cancelIdleCallback', vi.fn());
  const snapshot = emptySnapshot();
  const item = {
    kind: 'text' as const,
    id: 'note',
    collectionId: 'collection',
    position: 0,
    includeInExport: true,
    createdAt: '',
    updatedAt: '',
    markdownFilename: 'note.md',
  };
  snapshot.project.contentItems = [item];
  const context = { snapshot, collectionId: 'collection' };
  try {
    const hook = renderHook(() =>
      usePromptBundleController({
        getSavedContext: async () => context,
        bridge: {
          loadContentItem: async () => ({ item, markdown: 'example', contentRevision: 'one' }),
        } as unknown as PromptBundleControllerBridge,
        preload: { ...context, revision: 'one', includeSourceContext: false, includeRecognisedText: false },
      }),
    );
    await act(async () => {
      await hook.result.current.open();
    });
    expect(start).toHaveBeenCalledOnce();
    stop.mockClear();
    visibility.mockReturnValue(true);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(stop).toHaveBeenCalledOnce();
    visibility.mockReturnValue(false);
    act(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    expect(start).toHaveBeenCalledTimes(2);
    act(() => vi.advanceTimersByTime(1500));
    schedule.mockClear();
    act(() => hook.result.current.close());
    act(() => vi.advanceTimersByTime(1500));
    expect(schedule).not.toHaveBeenCalled();
    hook.unmount();
  } finally {
    cleanup();
    start.mockRestore();
    stop.mockRestore();
    visibility.mockRestore();
    vi.useRealTimers();
    vi.unstubAllGlobals();
  }
});

test('keeps an unchanged close quiet and schedules when editing makes preload eligible again', async () => {
  vi.useFakeTimers();
  const start = vi.spyOn(PromptBundleControllerEngine.prototype, 'preload').mockResolvedValue();
  const schedule = vi.fn(() => 1);
  vi.stubGlobal('requestIdleCallback', schedule);
  vi.stubGlobal('cancelIdleCallback', vi.fn());
  const snapshot = emptySnapshot();
  const context = { snapshot, collectionId: 'collection' };
  try {
    const hook = renderHook(
      ({ revision }) =>
        usePromptBundleController({
          getSavedContext: async () => context,
          bridge: {} as PromptBundleControllerBridge,
          preload: revision
            ? { ...context, revision, includeSourceContext: false, includeRecognisedText: false }
            : undefined,
        }),
      { initialProps: { revision: 'one' } },
    );
    await act(async () => {
      await hook.result.current.open();
    });
    act(() => hook.result.current.close());
    act(() => vi.advanceTimersByTime(10_000));
    expect(schedule).not.toHaveBeenCalled();
    hook.rerender({ revision: '' });
    hook.rerender({ revision: 'one' });
    act(() => vi.advanceTimersByTime(1499));
    expect(schedule).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(1));
    expect(schedule).toHaveBeenCalledOnce();
    hook.unmount();
  } finally {
    cleanup();
    start.mockRestore();
    vi.unstubAllGlobals();
    vi.useRealTimers();
  }
});
