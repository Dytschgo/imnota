import { snapshot, pasteFromAddMenu, renderApp, renderEditingProject } from './__tests__/app-fixtures';
import { COMMITTED_WRITE_WARNING, RESTORE_CONFIRMATION_FAILURE } from '../shared/write-outcome';
import { reloadWindow } from './app/reload-guard';
import { act, cleanup, fireEvent, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { ImnotaBridge, ProjectSnapshot } from '../shared/types';
import type { ProjectWatchEvent, WorkflowBridge } from '../shared/workflow-bridge';
import { useAppStore } from './store';
import { TOAST_ACTION_MS, TOAST_STATUS_MS } from './app/useToast';

describe('feedback controls', () => {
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
});
