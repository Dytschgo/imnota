// @vitest-environment node
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProjectWatchEvent } from '../src/shared/workflow-bridge.js';
import { emptyProject } from '../src/shared/utils.js';
import { CommittedWriteError } from './files.js';
import { ignoredProjectWatchPath, ProjectWatchManager, projectRevisionForSource } from './project-watch.js';

const temporary: string[] = [];
afterEach(async () => {
  await Promise.all(temporary.splice(0).map((item) => fs.rm(item, { recursive: true, force: true })));
});

async function fixture(
  overrides: { readWatchedFile?: (filePath: string) => Promise<Uint8Array | null> } = {},
) {
  const projectPath = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-watch-')));
  temporary.push(projectPath);
  const project = emptyProject('Watch', '');
  const projectFile = path.join(projectPath, 'project.json');
  await fs.writeFile(projectFile, JSON.stringify(project));
  let listener: (eventType: string, filename: string | Buffer | null) => void = () => undefined;
  const close = vi.fn();
  const events: ProjectWatchEvent[] = [];
  const manager = new ProjectWatchManager({
    randomId: () => 'watch-grant',
    createWatch: (_target, nextListener) => {
      listener = nextListener;
      return { close, on: vi.fn() };
    },
    loadSnapshot: async () => ({
      projectPath,
      project,
      thumbnails: {},
      recoveryFound: false,
    }),
    saveProject: async (_target, next) => {
      await fs.writeFile(projectFile, JSON.stringify(next));
      manager.recordSelfWrite(projectFile, JSON.stringify(next));
      return { projectPath, project: next, thumbnails: {}, recoveryFound: false };
    },
    emit: (event) => events.push(event),
    ...overrides,
  });
  return { manager, projectPath, projectFile, project, listener: () => listener, events, close };
}

describe('project file watch and compare-and-swap', () => {
  it('notifies the open project after another surface commits a known self-write without accepting its revision', async () => {
    const { manager, projectPath, projectFile, project, events } = await fixture();
    const grant = await manager.start(projectPath);
    const source = JSON.stringify({ ...project, name: 'Capture added' });
    await fs.writeFile(projectFile, source);
    manager.recordSelfWrite(projectFile, source);
    await manager.notifyProjectChanged(path.join(projectPath, '.'), 'A pending capture was added.');
    expect(events).toEqual([
      {
        watchId: grant.watchId,
        projectPath,
        kind: 'external-change',
        projectRevision: projectRevisionForSource(source),
        changedPaths: ['project.json'],
        message: 'A pending capture was added.',
      },
    ]);
    await expect(manager.compareAndSwap(grant.watchId, grant.projectRevision, project)).rejects.toMatchObject(
      {
        code: 'project-changed',
      },
    );
    await manager.notifyProjectChanged(path.join(projectPath, 'other'), 'Other project');
    manager.stopAll();
    await manager.notifyProjectChanged(projectPath, 'Closed project');
    expect(events).toHaveLength(1);
  });

  it('ignores a late event for the project.json it started from, then reports real changes', async () => {
    const { manager, projectPath, projectFile, project, listener, events } = await fixture();
    await manager.start(projectPath);
    listener()('rename', 'project.json');
    await new Promise((resolve) => setTimeout(resolve, 400));
    expect(events).toEqual([]);
    const original = await fs.readFile(projectFile);
    await fs.writeFile(projectFile, JSON.stringify({ ...project, name: 'Outside' }));
    listener()('rename', 'project.json');
    await vi.waitFor(() => expect(events).toHaveLength(1));
    // Going back to the first bytes is still news once a different version was reported.
    await fs.writeFile(projectFile, original);
    listener()('rename', 'project.json');
    await vi.waitFor(() => expect(events).toHaveLength(2));
    manager.stopAll();
  });

  it('reports a return to the own saved description after another version was loaded', async () => {
    const { manager, projectPath, listener, events } = await fixture();
    const { watchId } = await manager.start(projectPath);
    const description = path.join(projectPath, 'screen.md');
    const kept = path.join(projectPath, 'kept.md');
    for (const file of [description, kept]) {
      await fs.writeFile(file, 'Own');
      manager.recordSelfWrite(file, 'Own');
    }
    await fs.writeFile(description, 'Outside');
    await manager.reload(watchId);
    await fs.writeFile(description, 'Own');
    listener()('rename', 'screen.md');
    // The untouched file's late event is still recognized as the app's own.
    listener()('rename', 'kept.md');
    await vi.waitFor(() => expect(events).toHaveLength(1));
    expect(events[0].changedPaths).toEqual(['screen.md']);
    manager.stopAll();
  });

  it.each(['starting', 'own saved'])(
    'reports a return to the %s project.json after another version was loaded',
    async (version) => {
      const { manager, projectPath, projectFile, project, listener, events } = await fixture();
      const { watchId, projectRevision } = await manager.start(projectPath);
      if (version === 'own saved')
        await manager.compareAndSwap(watchId, projectRevision, { ...project, name: 'Own' });
      const original = await fs.readFile(projectFile);
      await fs.writeFile(projectFile, JSON.stringify({ ...project, name: 'Outside' }));
      await manager.reload(watchId);
      await fs.writeFile(projectFile, original);
      listener()('rename', 'project.json');
      await vi.waitFor(() => expect(events).toHaveLength(1));
      manager.stopAll();
    },
  );

  it('ignores internal export, trash, recovery, and screenshot transaction paths', () => {
    expect(ignoredProjectWatchPath('collections/001/exports/set/prompt.png')).toBe(true);
    expect(ignoredProjectWatchPath('.imnota-undo/token/manifest.json')).toBe(true);
    expect(ignoredProjectWatchPath('.imnota-transactions/txn-token/after-0001.bin')).toBe(true);
    expect(ignoredProjectWatchPath('.imnota-recovery.json')).toBe(true);
    expect(ignoredProjectWatchPath('collections/001/annotations/screenshot.json')).toBe(false);
  });

  it('debounces external changes while ignoring exports and known self revisions', async () => {
    const readWatchedFile = vi.fn((filePath: string) => fs.readFile(filePath).catch(() => null));
    const { manager, projectPath, projectFile, listener, events } = await fixture({ readWatchedFile });
    await manager.start(projectPath);
    vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] });
    try {
      listener()('rename', 'collections/001/exports/prompt.png');
      // Past the debounce window: an ignored path must not schedule or emit anything.
      await vi.advanceTimersByTimeAsync(220);
      expect(events).toEqual([]);

      const ownSource = JSON.stringify({ marker: 'self' });
      await fs.writeFile(projectFile, ownSource);
      manager.recordSelfWrite(projectFile, ownSource);
      listener()('change', 'project.json');
      await vi.advanceTimersByTimeAsync(220);
      // The debounced flush ran and compared the bytes; wait for that read, then confirm no event.
      expect(readWatchedFile).toHaveBeenCalledOnce();
      await readWatchedFile.mock.results[0]!.value;
      await vi.advanceTimersByTimeAsync(0);
      expect(events).toEqual([]);

      await fs.writeFile(projectFile, JSON.stringify({ marker: 'external' }));
      listener()('change', 'project.json');
      listener()('change', 'project.json');
      await vi.advanceTimersByTimeAsync(220);
      await vi.waitFor(() => expect(events).toHaveLength(1), { timeout: 2_000, interval: 25 });
      expect(events[0]).toMatchObject({ kind: 'external-change', changedPaths: ['project.json'] });
    } finally {
      vi.useRealTimers();
      manager.stopAll();
    }
  });

  it.each(['latest bytes', 'stale bytes'] as const)(
    'does not misclassify a self write that advances during a read returning %s',
    async (readResult) => {
      const projectPath = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-watch-race-')));
      temporary.push(projectPath);
      const projectFile = path.join(projectPath, 'project.json');
      await fs.writeFile(projectFile, JSON.stringify(emptyProject('Watch', '')));
      const callbacks: Array<{ run: () => void; timer: ReturnType<typeof setTimeout> }> = [];
      let listener: (eventType: string, filename: string | Buffer | null) => void = () => undefined;
      let releaseRead!: () => void;
      const readGate = new Promise<void>((resolve) => {
        releaseRead = resolve;
      });
      let readStarted!: () => void;
      const started = new Promise<void>((resolve) => {
        readStarted = resolve;
      });
      let firstReadCompleted!: () => void;
      const firstRead = new Promise<void>((resolve) => {
        firstReadCompleted = resolve;
      });
      let secondReadCompleted!: () => void;
      const secondRead = new Promise<void>((resolve) => {
        secondReadCompleted = resolve;
      });
      let reads = 0;
      let first = '';
      const events: ProjectWatchEvent[] = [];
      const project = emptyProject('Watch', '');
      const manager = new ProjectWatchManager({
        randomId: () => 'race-watch',
        createWatch: (_target, callback) => {
          listener = callback;
          return { close: vi.fn(), on: vi.fn() };
        },
        readWatchedFile: async (filePath) => {
          reads++;
          if (reads === 1) {
            readStarted();
            await readGate;
          }
          const source =
            reads === 1 && readResult === 'stale bytes'
              ? Buffer.from(first)
              : await fs.readFile(filePath).catch(() => null);
          if (reads === 1) firstReadCompleted();
          if (reads === 2) secondReadCompleted();
          return source;
        },
        schedule: (run) => {
          const timer = setTimeout(() => undefined, 60_000);
          callbacks.push({ run, timer });
          return timer;
        },
        loadSnapshot: async () => ({ projectPath, project, thumbnails: {}, recoveryFound: false }),
        saveProject: async () => ({ projectPath, project, thumbnails: {}, recoveryFound: false }),
        emit: (event) => events.push(event),
      });
      await manager.start(projectPath);
      // The one-time startup check has its own coverage; this case drives debounced flushes only.
      for (const { timer } of callbacks.splice(0)) clearTimeout(timer);
      first = JSON.stringify({ revision: 'first self write' });
      await fs.writeFile(projectFile, first);
      manager.recordSelfWrite(projectFile, first);
      listener('change', 'project.json');
      const firstFlush = callbacks.shift()!;
      clearTimeout(firstFlush.timer);
      firstFlush.run();
      await started;

      const second = JSON.stringify({ revision: 'second self write' });
      await fs.writeFile(projectFile, second);
      manager.recordSelfWrite(projectFile, second);
      releaseRead();
      await firstRead;
      await new Promise<void>((resolve) => setImmediate(resolve));
      if (readResult === 'stale bytes') {
        const recheck = callbacks.shift();
        expect(recheck).toBeDefined();
        clearTimeout(recheck!.timer);
        recheck!.run();
        await secondRead;
        await new Promise<void>((resolve) => setImmediate(resolve));
      }
      expect(events).toEqual([]);

      const external = JSON.stringify({ revision: 'external edit' });
      await fs.writeFile(projectFile, external);
      listener('change', 'project.json');
      const externalFlush = callbacks.shift()!;
      clearTimeout(externalFlush.timer);
      externalFlush.run();
      await vi.waitFor(() =>
        expect(events.filter((event) => event.kind === 'external-change')).toHaveLength(1),
      );
      expect(events[0]).toMatchObject({
        kind: 'external-change',
        projectRevision: projectRevisionForSource(external),
        changedPaths: ['project.json'],
      });
      manager.stopAll();
    },
  );

  it('refuses outside bytes after a normal metadata write and keeps the own-write marker', async () => {
    const projectPath = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-watch-')));
    temporary.push(projectPath);
    const project = emptyProject('Before', '');
    const projectFile = path.join(projectPath, 'project.json');
    await fs.writeFile(projectFile, JSON.stringify(project));
    const own = JSON.stringify({ ...project, name: 'Saved rename' });
    const external = JSON.stringify({ ...project, description: 'Outside edit' });
    const manager = new ProjectWatchManager({
      createWatch: () => ({ close: vi.fn(), on: vi.fn() }),
      loadSnapshot: async () => ({
        projectPath,
        project: JSON.parse(await fs.readFile(projectFile, 'utf8')),
        thumbnails: {},
        recoveryFound: false,
      }),
      saveProject: async () => {
        await fs.writeFile(projectFile, own);
        manager.recordSelfWrite(projectFile, own);
        await fs.writeFile(projectFile, external);
        return { projectPath, project, thumbnails: {}, recoveryFound: false };
      },
      emit: vi.fn(),
    });
    const grant = await manager.start(projectPath);
    await expect(
      manager.compareAndSwap(grant.watchId, grant.projectRevision, { ...project, name: 'Saved rename' }),
    ).rejects.toMatchObject({ code: 'project-changed' });
    expect(manager.hasSelfProjectRevision(projectPath, projectRevisionForSource(external))).toBe(false);
    expect(await fs.readFile(projectFile, 'utf8')).toBe(external);
    manager.stopAll();
  });

  it('rejects stale CAS and returns a fresh revision after a successful save', async () => {
    const { manager, projectPath, projectFile, project } = await fixture();
    const grant = await manager.start(projectPath);
    await fs.writeFile(projectFile, JSON.stringify({ external: true }));
    await expect(manager.compareAndSwap(grant.watchId, grant.projectRevision, project)).rejects.toMatchObject(
      {
        code: 'project-changed',
        retryable: true,
      },
    );

    const reloaded = await manager.reload(grant.watchId);
    const successful = await manager.compareAndSwap(grant.watchId, reloaded.projectRevision, project);
    expect(successful.projectRevision).toMatch(/^[a-f0-9]{64}$/);
    expect(successful.snapshot.projectRevision).toBe(successful.projectRevision);
  });

  it.each(['untyped error', 'other file', 'missing own marker'] as const)(
    'refuses committed CAS readback with %s',
    async (kind) => {
      const projectPath = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-watch-')));
      temporary.push(projectPath);
      const projectFile = path.join(projectPath, 'project.json');
      const project = emptyProject('Baseline', '');
      const source = JSON.stringify(project);
      await fs.writeFile(projectFile, source);
      const loadSnapshot = vi.fn(async () => ({
        projectPath,
        project,
        thumbnails: {},
        recoveryFound: false,
      }));
      const cause = Object.assign(new Error('EIO'), { code: 'EIO' });
      const failure =
        kind === 'untyped error'
          ? Object.assign(new Error('Not a committed write error'), {
              committed: true,
              filePath: projectFile,
            })
          : new CommittedWriteError(
              kind === 'other file' ? path.join(projectPath, 'note.md') : projectFile,
              cause,
            );
      const manager = new ProjectWatchManager({
        createWatch: () => ({ close() {}, on() {} }),
        loadSnapshot,
        saveProject: async () => {
          throw failure;
        },
        emit: vi.fn(),
      });
      try {
        const grant = await manager.start(projectPath);
        if (kind !== 'missing own marker') manager.recordSelfWrite(projectFile, source);
        await expect(
          manager.compareAndSwap(grant.watchId, grant.projectRevision, { ...project, name: 'Pending' }),
        ).rejects.toBe(failure);
        expect(loadSnapshot).not.toHaveBeenCalled();
        expect(await fs.readFile(projectFile, 'utf8')).toBe(source);
      } finally {
        manager.stopAll();
      }
    },
  );

  it.each(['project.json', 'screen.md'])(
    'reports a %s change that arrives while a reload is reading',
    async (changed) => {
      let reads = 0;
      let duringRead = async () => {};
      const f = await fixture({
        readWatchedFile: async (filePath) => {
          const bytes = await fs.readFile(filePath).catch(() => null);
          if (++reads === 2) await duringRead();
          return bytes;
        },
      });
      const { watchId } = await f.manager.start(f.projectPath);
      const description = path.join(f.projectPath, 'screen.md');
      await fs.writeFile(description, 'Own');
      f.manager.recordSelfWrite(description, 'Own');
      const outside = JSON.stringify({ ...f.project, name: 'Outside' });
      duringRead = async () => {
        if (changed === 'project.json') await fs.writeFile(f.projectFile, outside);
        else await fs.writeFile(description, 'Outside');
        f.listener()('rename', changed);
      };
      const { projectRevision } = await f.manager.reload(watchId);
      if (changed === 'project.json') expect(projectRevision).toBe(projectRevisionForSource(outside));
      else {
        await vi.waitFor(() => expect(f.events).toHaveLength(1));
        expect(f.events[0].changedPaths).toEqual(['screen.md']);
      }
      f.manager.stopAll();
    },
  );

  it('reports a return to the own version that is noticed while a slow reload is reading', async () => {
    let reads = 0;
    let duringRead = async () => {};
    const f = await fixture({
      readWatchedFile: async (filePath) => {
        if (++reads === 2) await duringRead();
        return fs.readFile(filePath).catch(() => null);
      },
    });
    const { watchId } = await f.manager.start(f.projectPath);
    const description = path.join(f.projectPath, 'screen.md');
    f.manager.recordSelfWrite(description, 'Own');
    await fs.writeFile(description, 'Outside');
    duringRead = async () => {
      await fs.writeFile(description, 'Own');
      f.listener()('rename', 'screen.md');
      // Longer than the watcher's debounce.
      await new Promise((resolve) => setTimeout(resolve, 400));
    };
    await f.manager.reload(watchId);
    expect(f.events).toEqual([]);
    await vi.waitFor(() => expect(f.events).toHaveLength(1));
    expect(f.events[0].changedPaths).toEqual(['screen.md']);
    f.manager.stopAll();
  });

  it('retries reload rather than pairing an older snapshot with a newer revision', async () => {
    const projectPath = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'imnota-watch-race-')));
    temporary.push(projectPath);
    const first = JSON.stringify({ revision: 'first' });
    const second = JSON.stringify({ revision: 'second' });
    const sources = [first, first, second, second, second];
    let snapshots = 0;
    const project = emptyProject('Stable', '');
    const manager = new ProjectWatchManager({
      randomId: () => 'race-watch',
      createWatch: () => ({ close: vi.fn(), on: vi.fn() }),
      readProjectSource: async () => sources.shift() ?? second,
      loadSnapshot: async () => {
        snapshots++;
        return { projectPath, project, thumbnails: {}, recoveryFound: false };
      },
      saveProject: async () => ({ projectPath, project, thumbnails: {}, recoveryFound: false }),
      emit: vi.fn(),
    });
    const grant = await manager.start(projectPath);
    const reloaded = await manager.reload(grant.watchId);
    expect(snapshots).toBe(2);
    expect(reloaded.projectRevision).toBe(projectRevisionForSource(second));
  });
});
