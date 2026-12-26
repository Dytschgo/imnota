import fs, { type FSWatcher } from 'node:fs';
import fsPromises from 'node:fs/promises';
import path from 'node:path';
import { createHash, randomUUID } from 'node:crypto';
import type {
  ProjectRevisionSnapshot,
  ProjectWatchEvent,
  ProjectWatchGrant,
} from '../src/shared/workflow-bridge.js';
import type { ProjectData } from '../src/shared/types.js';
import { NativeWorkflowError } from './workflow-errors.js';
import { CommittedWriteError } from './files.js';

const WATCH_DEBOUNCE_MS = 180;
// macOS delivers no events for changes made while a new watch is still starting. Local
// measurements lost about half of the immediate edits and none after 50 ms.
const WATCH_STARTUP_CHECK_MS = 500;

interface WatchHandle {
  close(): void;
  on(event: 'error', listener: (error: Error) => void): void;
}

export interface ProjectWatchDependencies {
  createWatch(
    projectPath: string,
    listener: (eventType: string, filename: string | Buffer | null) => void,
  ): WatchHandle;
  readProjectSource(projectPath: string): Promise<string>;
  readWatchedFile(filePath: string): Promise<Uint8Array | null>;
  loadSnapshot(projectPath: string): Promise<ProjectRevisionSnapshot['snapshot']>;
  saveProject(projectPath: string, project: ProjectData): Promise<ProjectRevisionSnapshot['snapshot']>;
  emit(event: ProjectWatchEvent): void;
  randomId(): string;
  schedule(callback: () => void, milliseconds: number): ReturnType<typeof setTimeout>;
}

interface WatchState {
  watchId: string;
  projectPath: string;
  projectRevision: string;
  watcher: WatchHandle;
  changedPaths: Set<string>;
  /** Reloads in progress. Their events wait until the loaded version is accepted. */
  reloads: number;
  selfFileRevisions: Map<string, string | null>;
  /** Until project.json first changes, the bytes this watch started from. */
  startRevision?: string;
  timer?: ReturnType<typeof setTimeout>;
  startupTimer?: ReturnType<typeof setTimeout>;
}

export function projectRevisionForSource(source: string | Uint8Array): string {
  return createHash('sha256').update(source).digest('hex');
}

function normalizedRelativePath(filename: string | Buffer | null): string {
  if (!filename) return 'project.json';
  return filename.toString().replaceAll('\\', '/').replace(/^\.\//, '');
}

export function ignoredProjectWatchPath(relativePath: string): boolean {
  const parts = relativePath.toLowerCase().split('/');
  const basename = parts.at(-1) ?? '';
  return (
    parts.includes('exports') ||
    parts.includes('.imnota-undo') ||
    parts.includes('.imnota-content-undo') ||
    parts.includes('.imnota-transactions') ||
    basename === '.imnota-recovery.json' ||
    basename === '.imnota-recovery-backup.json' ||
    basename.includes('.tmp-') ||
    basename.endsWith('.reservation')
  );
}

/** Production watcher factory, shared with the owned verification wrapper. */
export const createRealProjectWatch: ProjectWatchDependencies['createWatch'] = (projectPath, listener) => {
  const recursive = fs.watch(projectPath, { recursive: true }, listener);
  if (process.platform !== 'linux') return recursive;
  // Linux recursive watches can retain a file's old inode after atomic replacement.
  // Watch the stable parent too, so later project.json writes still reach revision checks.
  let metadata: FSWatcher;
  try {
    metadata = fs.watch(projectPath, { recursive: false }, (eventType, filename) => {
      if (normalizedRelativePath(filename) === 'project.json') listener(eventType, filename);
    });
  } catch (error) {
    recursive.close();
    throw error;
  }
  return {
    close: () => {
      recursive.close();
      metadata.close();
    },
    on: (event, handler) => {
      recursive.on(event, handler);
      metadata.on(event, handler);
    },
  };
};

const defaultDependencies: Omit<ProjectWatchDependencies, 'loadSnapshot' | 'saveProject' | 'emit'> = {
  createWatch: createRealProjectWatch,
  readProjectSource: (projectPath) => fsPromises.readFile(path.join(projectPath, 'project.json'), 'utf8'),
  readWatchedFile: (filePath) => fsPromises.readFile(filePath).catch(() => null),
  randomId: () => randomUUID(),
  schedule: (callback, milliseconds) => setTimeout(callback, milliseconds),
};

export class ProjectWatchManager {
  private readonly watches = new Map<string, WatchState>();
  private readonly dependencies: ProjectWatchDependencies;

  constructor(
    dependencies: Pick<ProjectWatchDependencies, 'loadSnapshot' | 'saveProject' | 'emit'> &
      Partial<Omit<ProjectWatchDependencies, 'loadSnapshot' | 'saveProject' | 'emit'>>,
  ) {
    this.dependencies = { ...defaultDependencies, ...dependencies };
  }

  async start(projectPath: string): Promise<ProjectWatchGrant> {
    const source = await this.dependencies.readProjectSource(projectPath);
    const projectRevision = projectRevisionForSource(source);
    const watchId = this.dependencies.randomId();
    if (!/^[a-zA-Z0-9_-]+$/.test(watchId) || this.watches.has(watchId))
      throw new NativeWorkflowError('watch-failure', 'Could not create a unique project watch.');
    const watcher = this.dependencies.createWatch(projectPath, (_eventType, filename) => {
      this.recordChange(watchId, normalizedRelativePath(filename));
    });
    const state: WatchState = {
      watchId,
      projectPath,
      projectRevision,
      watcher,
      changedPaths: new Set(),
      reloads: 0,
      selfFileRevisions: new Map(),
      startRevision: projectRevision,
    };
    watcher.on('error', (error) => {
      this.dependencies.emit({
        watchId,
        projectPath,
        kind: 'watch-error',
        changedPaths: [],
        message: error.message,
      });
    });
    this.watches.set(watchId, state);
    state.startupTimer = this.dependencies.schedule(() => {
      state.startupTimer = undefined;
      void this.checkStartup(state);
    }, WATCH_STARTUP_CHECK_MS);
    return { watchId, projectPath, projectRevision };
  }

  stop(watchId: string): void {
    const state = this.state(watchId);
    if (state.timer) clearTimeout(state.timer);
    if (state.startupTimer) clearTimeout(state.startupTimer);
    state.watcher.close();
    this.watches.delete(watchId);
  }

  stopAll(): void {
    for (const watchId of [...this.watches.keys()]) this.stop(watchId);
  }

  /** A separate native surface committed files without updating the watching renderer. */
  async notifyProjectChanged(projectPath: string, message: string): Promise<void> {
    const resolved = path.resolve(projectPath);
    const watchers = [...this.watches.values()].filter(
      (state) => path.resolve(state.projectPath) === resolved,
    );
    if (!watchers.length) return;
    const projectRevision = projectRevisionForSource(await this.dependencies.readProjectSource(projectPath));
    for (const state of watchers) {
      if (this.watches.get(state.watchId) !== state) continue;
      this.dependencies.emit({
        watchId: state.watchId,
        projectPath: state.projectPath,
        kind: 'external-change',
        projectRevision,
        changedPaths: ['project.json'],
        message,
      });
    }
  }

  stopProject(projectPath: string): void {
    const resolved = path.resolve(projectPath);
    for (const [watchId, state] of this.watches)
      if (path.resolve(state.projectPath) === resolved) this.stop(watchId);
  }

  /** Files whose accepted content is no longer the app's own last write. */
  private async staleMarkers(state: WatchState, markers: Array<[string, string | null]>): Promise<string[]> {
    const stale: string[] = [];
    for (const [relativePath, expected] of markers) {
      const source = await this.dependencies.readWatchedFile(path.join(state.projectPath, relativePath));
      if ((source === null ? null : projectRevisionForSource(source)) !== expected) stale.push(relativePath);
    }
    return stale;
  }

  async reload(watchId: string): Promise<ProjectRevisionSnapshot> {
    const state = this.state(watchId);
    // Changes reported before a read starts are part of what it returns. Later ones stay queued,
    // because the snapshot may have missed them.
    const covered = new Set<string>();
    const cover = (paths: string[]) => {
      for (const relativePath of paths)
        if (state.changedPaths.delete(relativePath)) covered.add(relativePath);
    };
    let accepted = false;
    state.reloads += 1;
    try {
      for (let attempt = 0; attempt < 3; attempt++) {
        cover([...state.changedPaths]);
        const before = await this.dependencies.readProjectSource(state.projectPath);
        const markers = [...state.selfFileRevisions].filter(
          ([relativePath]) => relativePath !== 'project.json',
        );
        const staleBefore = await this.staleMarkers(state, markers);
        cover([...state.changedPaths]);
        const snapshot = await this.dependencies.loadSnapshot(state.projectPath);
        const stale = new Set([...staleBefore, ...(await this.staleMarkers(state, markers))]);
        cover(['project.json']);
        const after = await this.dependencies.readProjectSource(state.projectPath);
        const projectRevision = projectRevisionForSource(after);
        if (projectRevisionForSource(before) !== projectRevision) continue;
        for (const [relativePath, revision] of markers)
          // Keep a newer marker from a save that finished while this reload was reading.
          if (stale.has(relativePath) && state.selfFileRevisions.get(relativePath) === revision)
            state.selfFileRevisions.delete(relativePath);
        state.projectRevision = projectRevision;
        // Neither known version may hide a later return to it.
        if (projectRevision !== state.startRevision) state.startRevision = undefined;
        if (projectRevision !== state.selfFileRevisions.get('project.json'))
          state.selfFileRevisions.delete('project.json');
        accepted = true;
        return { snapshot: { ...snapshot, projectRevision }, projectRevision };
      }
    } finally {
      state.reloads -= 1;
      const waiting = accepted ? [...state.changedPaths] : [...state.changedPaths, ...covered];
      for (const relativePath of waiting) this.recordChange(watchId, relativePath);
    }
    throw new NativeWorkflowError(
      'project-changed',
      'The project kept changing while it was reloaded. Wait for file changes to settle and try again.',
      true,
    );
  }

  async compareAndSwap(
    watchId: string,
    expectedRevision: string,
    project: ProjectData,
  ): Promise<ProjectRevisionSnapshot> {
    const state = this.state(watchId);
    const currentRevision = projectRevisionForSource(
      await this.dependencies.readProjectSource(state.projectPath),
    );
    if (currentRevision !== expectedRevision)
      throw new NativeWorkflowError(
        'project-changed',
        'The project changed on disk. Review and reload it before saving metadata.',
        true,
        { currentRevision },
      );
    let warning: CommittedWriteError | undefined;
    let committedRevision: string | undefined;
    try {
      await this.dependencies.saveProject(state.projectPath, project);
      committedRevision = state.selfFileRevisions.get('project.json') ?? undefined;
    } catch (error) {
      // Only this metadata file's commit can complete this CAS. Sidecar/journal commits
      // cannot authorize it, and a readback alone must never bless external bytes.
      const ownRevision = state.selfFileRevisions.get('project.json');
      if (
        !(error instanceof CommittedWriteError) ||
        path.resolve(error.filePath) !== path.join(state.projectPath, 'project.json') ||
        !ownRevision
      )
        throw error;
      warning = error;
      committedRevision = ownRevision;
    }
    let saved: ProjectRevisionSnapshot;
    try {
      saved = await this.reload(watchId);
    } catch (error) {
      if (!warning) throw error;
      throw new NativeWorkflowError(
        'io-failure',
        `${warning.message} Committed project details could not be confirmed: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    if (saved.projectRevision !== committedRevision)
      throw new NativeWorkflowError(
        'project-changed',
        `${warning ? warning.message + ' ' : ''}The project changed again on disk. Review and reload it before saving metadata.`,
        true,
      );
    if (warning) {
      saved.snapshot = {
        ...saved.snapshot,
        warnings: [...(saved.snapshot.warnings ?? []), warning.message],
      };
    }
    state.selfFileRevisions.set('project.json', saved.projectRevision);
    return saved;
  }

  hasSelfProjectRevision(projectPath: string, revision: string): boolean {
    const resolved = path.resolve(projectPath);
    return [...this.watches.values()].some(
      (state) =>
        path.resolve(state.projectPath) === resolved &&
        state.selfFileRevisions.get('project.json') === revision,
    );
  }

  recordSelfWrite(filePath: string, source: string | Uint8Array): void {
    this.recordSelfRevision(filePath, projectRevisionForSource(source));
  }

  recordSelfDelete(filePath: string): void {
    this.recordSelfRevision(filePath, null);
  }

  private recordSelfRevision(filePath: string, revision: string | null): void {
    const resolved = path.resolve(filePath);
    for (const state of this.watches.values()) {
      const relative = path.relative(state.projectPath, resolved).replaceAll('\\', '/');
      if (relative.startsWith('../') || path.isAbsolute(relative) || ignoredProjectWatchPath(relative))
        continue;
      state.selfFileRevisions.set(relative, revision);
      if (relative === 'project.json') state.startRevision = undefined;
      if (relative.toLowerCase() === 'project.json' && revision !== null) state.projectRevision = revision;
    }
  }

  private state(watchId: string): WatchState {
    const state = this.watches.get(watchId);
    if (!state) throw new NativeWorkflowError('watch-failure', 'Project watch was not found or is closed.');
    return state;
  }

  private recordChange(watchId: string, relativePath: string): void {
    const state = this.watches.get(watchId);
    const parts = relativePath.split('/');
    if (
      !state ||
      !relativePath ||
      path.isAbsolute(relativePath) ||
      parts.includes('..') ||
      ignoredProjectWatchPath(relativePath)
    )
      return;
    if (relativePath === 'project.json' && state.startupTimer) {
      // Events for this file now arrive, so its normal flush covers the startup interval.
      clearTimeout(state.startupTimer);
      state.startupTimer = undefined;
    }
    state.changedPaths.add(relativePath);
    if (state.timer) clearTimeout(state.timer);
    state.timer = this.dependencies.schedule(() => void this.flush(state), WATCH_DEBOUNCE_MS);
  }

  /** Find a project.json edit that the operating system never reported while the watch started. */
  private async checkStartup(state: WatchState): Promise<void> {
    const before = state.projectRevision;
    // A missing or unreadable project is reported by the operation that needs it.
    const source = await this.dependencies.readProjectSource(state.projectPath).catch(() => null);
    if (source === null) return;
    const revision = projectRevisionForSource(source);
    // A local save or reload during the read has its own marker and event handling.
    if (state.projectRevision !== before || revision === before) return;
    // Reuse the normal debounce and self-write checks. A stopped watch is ignored there.
    this.recordChange(state.watchId, 'project.json');
  }

  private async flush(state: WatchState): Promise<void> {
    state.timer = undefined;
    if (!state.changedPaths.size || state.reloads) return;
    const changedPaths = [...state.changedPaths].sort();
    state.changedPaths.clear();
    try {
      const externalPaths: string[] = [];
      for (const relativePath of changedPaths) {
        const hasExpected = state.selfFileRevisions.has(relativePath);
        const expected = state.selfFileRevisions.get(relativePath);
        if (hasExpected) {
          const source = await this.dependencies.readWatchedFile(path.join(state.projectPath, relativePath));
          const revision = source === null ? null : projectRevisionForSource(source);
          const latestExpected = state.selfFileRevisions.get(relativePath);
          if (latestExpected !== expected && state.selfFileRevisions.has(relativePath)) {
            // A newer local write landed during the read. The bytes may be from either
            // revision; check the latest marker or inspect the path on another flush.
            if (revision === latestExpected) continue;
            this.recordChange(state.watchId, relativePath);
            continue;
          }
          if (revision === expected) continue;
          state.selfFileRevisions.delete(relativePath);
        }
        const stat = await fsPromises.stat(path.join(state.projectPath, relativePath)).catch(() => null);
        if (stat?.isDirectory()) continue;
        externalPaths.push(relativePath);
      }
      if (!externalPaths.length) return;
      const revision = projectRevisionForSource(await this.dependencies.readProjectSource(state.projectPath));
      // macOS can report a write from just before the watch started. Those bytes are already known.
      const reported =
        revision === state.startRevision
          ? externalPaths.filter((changed) => changed !== 'project.json')
          : externalPaths;
      if (reported === externalPaths) state.startRevision = undefined;
      if (!reported.length) return;
      this.dependencies.emit({
        watchId: state.watchId,
        projectPath: state.projectPath,
        kind: 'external-change',
        projectRevision: revision,
        changedPaths: reported,
      });
    } catch (error) {
      this.dependencies.emit({
        watchId: state.watchId,
        projectPath: state.projectPath,
        kind: 'watch-error',
        changedPaths,
        message: error instanceof Error ? error.message : String(error),
      });
    }
  }
}
